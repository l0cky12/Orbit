import { useEffect, useLayoutEffect, type FormEvent, type KeyboardEvent } from "react";
import { desktopTarget } from "../../core/desktop-intent";
import { decision, desktopChat, offerDesktop } from "../../ui/desktop-chat";
import type { Bot } from "../../core/types";
import { cloudNameOf } from "../../core/voice/config";
import { cx } from "../../lib/cx";
import { useStore } from "../../lib/store";
import { heightOf } from "../../core/voice/loudness";
import { dictationLevels } from "../../native/dictation";
import {
  cancelDictation, finishDictation, startDictation, startVoiceChat, writeMessage,
} from "../../ui/actions";
import { pendingClarification, useItems, useView, view } from "../../ui/session";
import { cancelSetup, submitRoutine } from "../routines/RoutineSetup";
import { Icon } from "../Icon";
import { PickerTrigger } from "../models/PickerTrigger";
import { keepEndAboveFiles, onPasteFiles, sendWithFiles, useFileDrop, usePending } from "./attachments";
import { PendingFiles } from "./AttachmentViews";
import { ChatFollowUpList, useChatFollowUps } from "./ChatFollowUps";
import { foldCall } from "../overlays/call-stage";
import { useSelection } from "./use-selection";
import { fitComposer } from "./fit-composer";
import { openComposerMenu } from "./menus";
import { SlashMenu, useSlashMenu } from "./SlashMenu";

export type ComposerMode = "dictate" | "idle";

function DictationWave() {
  const history = useStore(dictationLevels, (levels) => levels.history);
  return (
    <span className="wave" aria-hidden="true">
      {history.map((rms, i) => {
        return <i key={i} style={{ height: 2.5 + heightOf(rms) * 19.5 }} />;
      })}
    </span>
  );
}

export function Composer({ bot, mode }: { bot: Bot; mode: ComposerMode }) {
  const draft = useView((v) => v.drafts[bot.id] ?? "");
  useSelection(draft, (value) => writeMessage(bot.id, value));
  const spelling = useView((v) => v.prefs.spelling);
  const wordWrap = useView((v) => v.prefs.wordWrap);
  const files = usePending(bot.id);
  const setup = useView(v => v.routineSetups?.[bot.id]);
  const followUps = useChatFollowUps(bot, draft);
  useFileDrop(bot.id);
  useLayoutEffect(fitComposer);
  useLayoutEffect(keepEndAboveFiles, [files.length > 0]);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (mode !== "idle") return;
    // The answer to a typed message shows in the chat, which an open call would hide.
    foldCall();
    if (followUps.isRetry) void followUps.change("enqueue");
    else if (setup && !setup.request) submitRoutine(bot, setup, draft);
    else {
      if (setup?.saved && draft.trim()) cancelSetup(bot.id);
      if (!setup?.request && offerDesktop(bot, draft)) return;
      sendWithFiles(bot.id, draft);
    }
  };
  return (
    <>
      {mode === "dictate" && <DictationStatus />}
      {setup && !setup.request && <div className="setup-mode">
        {setup.edit ? "Edit routine" : "Create routine"}
        <button type="button" onClick={() => cancelSetup(bot.id)}>Cancel</button>
      </div>}
      <PendingFiles botId={bot.id} files={files} />
      <DesktopDecision botId={bot.id} />
      {mode === "idle" && <ChatFollowUpList {...followUps} />}
      {mode === "idle" && followUps.problem && <small className="chat-follow-up-problem" role="alert">{followUps.problem}</small>}
      <form
        className={cx("composer", mode === "idle" && (draft.trim() || files.length > 0) && "has-text")}
        id="composer"
        data-mode={mode}
        onSubmit={onSubmit}
        onPaste={(event) => onPasteFiles(bot.id, event)}
      >
        <Writing
          dictating={mode === "dictate"} bot={bot} draft={draft} spelling={spelling} wordWrap={wordWrap}
          canSend={!followUps.isRetry || !followUps.busy}
        />
      </form>
    </>
  );
}

function DesktopDecision({ botId }: { botId: string }) {
  const request = useStore(desktopChat, state => state.request);
  useEffect(() => () => {
    if (desktopChat.get().request?.botId === botId) decision?.cancel();
  }, [botId]);
  if (!request || request.botId !== botId) return null;
  const { phase, selection } = request;
  const target = desktopTarget(request.text);
  return <div className="chat-follow-ups" role="status">
    {phase === "driver" ? <>
      <p>This build cannot invoke $cua-driver. No action was taken.</p>
      <button type="button" className="pill is-quiet" onClick={() => void decision?.prepare()}>Review native Computer Use instead</button>
    </> : phase === "ready" && selection ? <>
      <p>Native Computer Use · {target ?? "Desktop"} · One hands-free session for this draft.
        {target && !/\b(gui|switch to|existing|graphical interface)\b/i.test(request.text) && " Skydocked may open the app if closed."} It can switch windows, click, type and use shortcuts.
        {" "}{selection.provider} / {selection.model} receives screenshots of all monitors and up to 20 eligible window titles, including covered windows. Close private content first.</p>
      <button type="button" className="pill is-quiet" onClick={() => void decision?.approve()}>Start once</button>
    </> : <p>{phase === "running" ? "Computer Use is running. Stop with Ctrl+Alt+Escape." : "Checking this chat and its vision model…"}</p>}
    {phase !== "running" && <button type="button" className="pill is-bare" onClick={() => decision?.cancel()}>Cancel</button>}
  </div>;
}

function Writing({ bot, draft, spelling, wordWrap, dictating, canSend }: {
  dictating: boolean; bot: Bot; draft: string; spelling: boolean; wordWrap: boolean; canSend: boolean;
}) {
  const items = useItems(bot.id);
  const asked = pendingClarification(items) || items.some((item) => item.kind === "question" && item.state === "open");
  const slash = useSlashMenu(bot.id, draft);
  const onKeyDown = (event: KeyboardEvent) => {
    if (dictating) return;
    slash.onKeyDown(event);
    if (event.defaultPrevented || event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    if (view.get().prefs.modifierSend && !event.ctrlKey) return;
    event.preventDefault();
    if (!event.repeat && canSend) event.currentTarget.closest("form")?.requestSubmit();
  };
  return (
    <>
      <button
        type="button"
        className="composer-button"
        data-action="composer-menu"
        aria-label="Attach"
        aria-haspopup="menu"
        onClick={({ currentTarget }) => openComposerMenu(currentTarget, bot.id)}
      >
        <Icon name="plus" size={20} />
      </button>
      <textarea
        id="composer-input"
        readOnly={dictating}
        rows={1}
        spellCheck={spelling}
        wrap={wordWrap ? "soft" : "off"}
        aria-label="Message"
        placeholder={asked ? "Type your answer, or talk about something else" : `Message ${bot.name}`}
        value={draft}
        onChange={({ target }) => {
          writeMessage(bot.id, target.value);
          slash.track(target);
        }}
        onKeyDown={onKeyDown}
        {...slash.field}
      />
      {!dictating && slash.menu && <SlashMenu {...slash.menu} />}
      <PickerTrigger />
      {dictating ? <DictationControls /> : <MessageControls canSend={canSend} />}
    </>
  );
}

function MessageControls({ canSend }: { canSend: boolean }) {
  const calling = useView((v) => v.voiceChat !== null);
  return (
    <>
      {!calling && <button type="button" className="composer-button" data-action="dictate" aria-label="Dictate" data-tip="Dictate  Ctrl D" onClick={startDictation}>
        <Icon name="mic" size={17} />
      </button>}
      <span className="composer-swap">
        {!calling && <button type="button" className="composer-button is-fill voice-button" data-action="voice-chat" aria-label="Start voice chat" onClick={startVoiceChat}>
          <Icon name="voice" size={17} />
        </button>}
        <button type="submit" className="composer-button is-fill send-button" aria-label="Send" disabled={!canSend}>
          <Icon name="arrowUp" size={16} />
        </button>
      </span>
    </>
  );
}

const DICTATION_NOTES = {
  simulated: "Simulated dictation",
  opening: "Opening the microphone",
  listening: "Listening",
  writing: "Writing the text",
  cleaning: "Cleaning up the text",
};

const DictationStatus = () => {
  const recording = useView((v) => v.recording) ?? "simulated";
  const provider = useView((v) => cloudNameOf(v.prefs.voice));
  const place = recording === "listening" ? (provider ? ` for ${provider}` : " on this computer") : "";
  const listening = recording === "listening" || recording === "simulated";
  const note = DICTATION_NOTES[recording] + place;
  return (
    <div className="dictation-status" role="status" title={note}>
      {listening && <DictationWave />}
      <small className="composer-note">{note}</small>
    </div>
  );
};

const DictationControls = () => {
  const processing = useView((v) => v.recording === "writing" || v.recording === "cleaning");
  return (
    <>
      <button
        type="button" className="composer-button" data-action="dictate-done" aria-label="Stop and use dictated text"
        data-tip="Stop and use dictated text  Ctrl D" disabled={processing} onClick={finishDictation}
      />
      <button type="button" className="composer-button" data-action="dictate-cancel" aria-label="Cancel dictation" data-tip="Cancel dictation  Esc" onClick={cancelDictation}>
        <Icon name="close" size={15} />
      </button>
    </>
  );
};
