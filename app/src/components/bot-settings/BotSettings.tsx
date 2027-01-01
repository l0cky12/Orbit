import { useCallback, useEffect, useRef, useState } from "react";
import { ABOUT_LIMIT, BOT_NAME_LIMIT, type Bot, type BotPatch } from "../../core/types";
import { cx } from "../../lib/cx";
import { useStore } from "../../lib/store";
import { useVoiceOf } from "../../ui/bot-voices";
import { closeDialog, openDialog, openMenu } from "../../ui/overlay-state";
import { botComputers, core, useWorld } from "../../ui/session";
import { Avatar, cssVars } from "../Avatar";
import { outline } from "../avatar-shapes";
import { VoicePicker } from "../details/VoicePicker";
import { isLastBot } from "../../core/first-bot";
import { confirmDelete } from "../dialogs/bot-dialogs";
import { openComputer } from "../dialogs/computer";
import { LookPicker } from "../dialogs/look-picker";
import { openShare } from "../dialogs/share";
import { Icon } from "../Icon";
import { AppsSetting } from "./Apps";
import "./bot-settings.css";
import { GrowingArea, GrowingInput } from "./GrowingText";
import { Knowledge } from "./Knowledge";
import { ModelSettings } from "./Model";
import { Rules } from "./Rules";
import { Setting } from "./Setting";
import { useAutosave } from "./use-autosave";

const SAVED_MS = 1800;
const WAVE = [30, 58, 84, 100, 72, 40, 90];

type Save = (patch: BotPatch) => void;

function Name({ bot, save }: { bot: Bot; save: Save }) {
  const [name, setName] = useState(bot.name);
  // Typing saves on the way, so an emptied field goes back to the name from before the edit.
  const before = useRef(bot.name);
  const { queue, flush } = useAutosave(bot.name, (text) => text && save({ name: text }), setName);
  return (
    <GrowingInput
      className="bot-name" aria-label="Name" dir="auto" maxLength={BOT_NAME_LIMIT} value={name}
      onChange={({ target }) => {
        setName(target.value);
        queue(target.value.trim() || before.current);
      }}
      onFocus={() => {
        before.current = bot.name;
      }}
      onKeyDown={({ key, nativeEvent, currentTarget }) => {
        if (key === "Enter" && !nativeEvent.isComposing) currentTarget.blur();
      }}
      onBlur={() => {
        flush();
        setName(name.trim() || before.current);
      }}
    />
  );
}

function Profile({ bot, save, focused }: { bot: Bot; save: Save; focused: boolean }) {
  const [about, setAbout] = useState(bot.about);
  const { queue, flush } = useAutosave(bot.about, (text) => save({ about: text }), setAbout);
  const field = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focused) field.current?.querySelector("textarea")?.focus();
  }, [focused]);
  return (
    <div ref={field}>
      <GrowingArea
        className="bot-about" aria-label="Profile" placeholder="What is this Bot for?" maxLength={ABOUT_LIMIT} value={about} onBlur={flush}
        onChange={({ target }) => {
          setAbout(target.value);
          queue(target.value.trim());
        }}
      />
    </div>
  );
}

function Look({ bot, save, open }: { bot: Bot; save: Save; open: boolean }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className={cx("bot-look", open && "is-open")} id="bot-look" inert={!open}>
      <div><LookPicker look={bot} onChoose={save} busy={busy} setBusy={setBusy} /></div>
    </div>
  );
}

function Voice({ bot }: { bot: Bot }) {
  const { name } = useVoiceOf(bot);
  return (
    <Setting
      name="voice" label="Voice" value={name} opens="dialog"
      picture={<i className="bot-wave">{WAVE.map((height, index) => <i style={{ height: `${height}%` }} key={index} />)}</i>}
      onOpen={(anchor) => openMenu(anchor, [{ body: <VoicePicker botId={bot.id} menu /> }], { width: 316, className: "menu-voices", dialogLabel: `Voice of ${bot.name}` })}
    />
  );
}

function Computer({ bot }: { bot: Bot }) {
  const place = useStore(botComputers, ({ places }) => places[bot.id]);
  const isAwake = !!place || bot.computer.state === "awake";
  return (
    <Setting
      name="computer" label="Computer" value={place ? place.box : isAwake ? "Awake" : "Asleep"} onOpen={() => openComputer(bot.id)}
      picture={<i className={cx("bot-tile bot-screen", isAwake && "is-awake")}><Avatar bot={bot} size="24px" state={isAwake ? "idle" : "sleeping"} /></i>}
    />
  );
}

function Page({ bot, focus }: { bot: Bot; focus: "profile" | undefined }) {
  const [saves, setSaves] = useState(0);
  const [showsSaved, setShowsSaved] = useState(false);
  const [editsLook, setEditsLook] = useState(false);
  const said = useCallback(() => setSaves((count) => count + 1), []);
  useEffect(() => {
    if (!saves) return;
    setShowsSaved(true);
    const timer = setTimeout(() => setShowsSaved(false), SAVED_MS);
    return () => clearTimeout(timer);
  }, [saves]);
  const isLast = useWorld(({ bots }) => isLastBot(bots, bot.id));
  const save = (patch: BotPatch) => {
    core.updateBot({ botId: bot.id, patch });
    said();
  };
  return (
    <div className="bot-page scrolls" style={cssVars({ "--tone": `var(--bot-${bot.color})` })}>
      <div className="bot-cover" aria-hidden="true"><svg viewBox="0 0 100 100"><path d={outline(bot.shape)} /></svg></div>
      <header className="bot-bar">
        <button type="button" data-action="close-dialog" aria-label="Back to chat" onClick={closeDialog}><Icon name="chevronRight" size={17} />Chat</button>
        <span className={cx("bot-saved", showsSaved && "is-shown")} role="status">{showsSaved && "Saved"}</span>
        <button type="button" data-action="share" onClick={openShare}><Icon name="share" size={17} />{bot.shared ? "Shared" : "Share"}</button>
      </header>
      <div className="bot-column">
        <div className="bot-hero">
          <Avatar bot={bot} size="var(--bot-face)" track />
          <button type="button" className="bot-soft" aria-expanded={editsLook} aria-controls="bot-look" onClick={() => setEditsLook(!editsLook)}>
            <Icon name="edit" size={17} />{editsLook ? "Done" : "Edit look"}
          </button>
        </div>
        <Name bot={bot} save={save} />
        <Look bot={bot} save={save} open={editsLook} />
        <Profile bot={bot} save={save} focused={focus === "profile"} />
        <div className="bot-body">
          <div className="bot-settings">
            <ModelSettings bot={bot} save={(selection) => save({ selection })} />
            <Voice bot={bot} />
            <Computer bot={bot} />
            <AppsSetting botId={bot.id} onSaved={said} />
          </div>
          <div className="bot-words">
            <Rules instructions={bot.instructions ?? ""} save={(instructions) => save({ instructions })} />
            <Knowledge botId={bot.id} />
          </div>
        </div>
        {!isLast && <button type="button" className="bot-delete" data-action="delete-bot" onClick={() => confirmDelete(bot.id)}><Icon name="trash" size={15} />Delete Bot</button>}
      </div>
    </div>
  );
}

function BotSettings({ botId, focus }: { botId: string; focus: "profile" | undefined }) {
  const bot = useWorld((world) => world.bots.find(({ id }) => id === botId));
  const isGone = !bot;
  const place = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (isGone) place.current?.closest("dialog")?.close();
  }, [isGone]);
  return <div className="bot-page-frame" ref={place}>{bot && <Page bot={bot} focus={focus} />}</div>;
}

export const openBotSettings = ({ id, name }: Bot, focus?: "profile") =>
  openDialog({ className: "bot-manager", label: `Manage ${name}`, body: <BotSettings botId={id} focus={focus} /> });
