import { useEffect, useLayoutEffect, useState, type FormEvent, type KeyboardEvent } from "react";
import { cancelDesktopMode, decision, desktopChat, leaveDesktopChat, offerDesktop, stopDesktop } from "../../ui/desktop-chat";
import type { Bot } from "../../core/types";
import { QUESTIONS } from "../../core/interview";
import { cloudNameOf } from "../../core/voice/config";
import { cx } from "../../lib/cx";
import { useStore } from "../../lib/store";
import { heightOf } from "../../core/voice/loudness";
import { dictationLevels } from "../../native/dictation";
import { troubleOf } from "../../native/bridge";
import {
  cancelDictation, finishDictation, focusComposer, startDictation, startVoiceChat, writeMessage,
} from "../../ui/actions";
import { useQuestion } from "../../ui/interview";
import { hasOpenQuestion, useItems, useView, view } from "../../ui/session";
import { cancelChange, changeInDraft, submitChange } from "../routines/change-in-chat";
import { cancelSetup, submitRoutine } from "../routines/RoutineSetup";
import { Icon } from "../Icon";
import { useMeetingMenu } from "../meetings/Meetings";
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

export function Composer({ bot, mode, alwaysShowSend = false }: { bot: Bot; mode: ComposerMode; alwaysShowSend?: boolean }) {
  const draft = useView((v) => v.drafts[bot.id] ?? "");
  useSelection(draft, (value) => writeMessage(bot.id, value));
  const spelling = useView((v) => v.prefs.spelling);
  const wordWrap = useView((v) => v.prefs.wordWrap);
  const files = usePending(bot.id);
  const setup = useView(v => v.routineSetups?.[bot.id]);
  const change = changeInDraft(bot, draft);
  const [refused, setRefused] = useState({ draft: "", problem: "" });
  const problem = refused.draft === draft ? refused.problem : "";
  const armed = useStore(desktopChat, state => state.armed === bot.id);
  useEffect(() => () => leaveDesktopChat(bot.id), [bot.id]);
  useEffect(() => { if (setup) cancelDesktopMode(bot.id); }, [setup, bot.id]);
  const followUps = useChatFollowUps(bot, draft);
  const showSend = mode === "idle" && (alwaysShowSend || draft.trim().length > 0 || files.length > 0);
  const canSend = !followUps.isRetry || !followUps.busy;
  useFileDrop(bot.id);
  useLayoutEffect(fitComposer, [bot.id, draft, wordWrap, files.length, mode, Boolean(setup), Boolean(change), problem, armed, followUps.queue, Boolean(followUps.problem)]);
  useLayoutEffect(keepEndAboveFiles, [files.length > 0]);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (mode !== "idle") return;
    if (!alwaysShowSend && event.currentTarget.querySelector(".send-button:focus-visible")) focusComposer();
    // The answer to a typed message shows in the chat, which an open call would hide.
    foldCall();
    if (armed) {
      if (!setup) offerDesktop(bot, draft);
      return;
    }
    if (change) {
      void submitChange(bot, draft, change).catch(troubleOf).then((found) => setRefused({ draft, problem: found }));
      return;
    }
    if (followUps.isRetry) void followUps.change("enqueue");
    else if (setup && !setup.request) submitRoutine(bot.id, setup, draft);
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
        Create routine
        <button type="button" onClick={() => cancelSetup(bot.id)}>Cancel</button>
      </div>}
      {change?.routine && !armed && <div className="setup-mode">
        Change routine
        <button type="button" data-action="cancel-change" onClick={() => cancelChange(bot.id, change.want)}>Cancel</button>
      </div>}
      {problem && <small className="chat-follow-up-problem" role="alert">{problem}</small>}
      {armed && <div className="setup-mode" role="status">
        <span>Computer Use · Full desktop</span>
        <button type="button" onClick={() => { cancelDesktopMode(bot.id); focusComposer(); }}>Cancel</button>
      </div>}
      <PendingFiles botId={bot.id} files={files} />
      <DesktopDecision botId={bot.id} />
      {mode === "idle" && <ChatFollowUpList {...followUps} />}
      {mode === "idle" && followUps.problem && <small className="chat-follow-up-problem" role="alert">{followUps.problem}</small>}
      <form
        className={cx("composer", showSend && "has-text")}
        id="composer"
        data-mode={mode}
        onSubmit={onSubmit}
        onPaste={(event) => onPasteFiles(bot.id, event)}
      >
        <Writing
          armed={armed} dictating={mode === "dictate"} bot={bot} draft={draft} spelling={spelling} wordWrap={wordWrap}
          canSend={canSend}
        />
        {mode === "dictate" ? <DictationControls /> : <MessageControls canSend={canSend} showSend={showSend} />}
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
  const { phase, selection, step, route: { program, browser } } = request;
  const page = browser && (browser.url === undefined ? "the open tab" : browser.url === "about:blank" ? "a new tab" : new URL(browser.url).host);
  const where = program ?? (browser ? `${page} in ${browser.name ?? "your browser"}` : "your desktop");
  return <div className="chat-follow-ups" role="status">
    {phase === "driver" ? <>
      <p>This build cannot invoke $cua-driver. No action was taken.</p>
      <button type="button" className="pill is-quiet" onClick={() => void decision?.run()}>Use native Computer Use instead</button>
    </> : <p>{phase === "running" ? `${selection?.model} is working in ${where}. Press Esc to stop.` : `Starting Computer Use in ${where}…`}</p>}
    {step && <p className="desktop-step" title={step}>{step}</p>}
    <button type="button" className="pill is-bare" onClick={() => { stopDesktop(); focusComposer(); }}>{phase === "running" ? "Stop" : "Cancel"}</button>
  </div>;
}

function Writing({ armed, bot, draft, spelling, wordWrap, dictating, canSend }: {
  armed: boolean; dictating: boolean; bot: Bot; draft: string; spelling: boolean; wordWrap: boolean; canSend: boolean;
}) {
  const openMeetings = useMeetingMenu(bot);
  const items = useItems(bot.id);
  const asked = hasOpenQuestion(items);
  const question = useQuestion(bot.id);
  const hint = question === null ? undefined : QUESTIONS[question]?.hint;
  const slash = useSlashMenu(bot.id, draft);
  const onKeyDown = (event: KeyboardEvent) => {
    if (dictating) return;
    if (!armed) slash.onKeyDown(event);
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
        onClick={({ currentTarget }) => openComposerMenu(currentTarget, bot.id, openMeetings)}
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
        placeholder={armed ? "What should Computer Use do?" : hint ?? (asked ? "Type your answer, or talk about something else" : `Message ${bot.name}`)}
        value={draft}
        onChange={({ target }) => {
          writeMessage(bot.id, target.value);
          if (!armed) slash.track(target);
        }}
        onKeyDown={onKeyDown}
        {...slash.field}
      />
      {!armed && !dictating && slash.menu && <SlashMenu {...slash.menu} />}
      <PickerTrigger />
    </>
  );
}

function MessageControls({ canSend, showSend }: { canSend: boolean; showSend: boolean }) {
  const calling = useView((v) => v.voiceChat !== null);
  return (
    <>
      {!calling && <button type="button" className="composer-button" data-action="dictate" aria-label="Dictate" data-tip="Dictate  Ctrl D" onClick={startDictation}>
        <Icon name="mic" size={17} />
      </button>}
      <span className="composer-swap">
        {!calling && <button type="button" className="composer-button is-fill voice-button" data-action="voice-chat" aria-label="Start voice chat" inert={showSend} onClick={startVoiceChat}>
          <Icon name="voice" size={17} />
        </button>}
        <button type="submit" className="composer-button is-fill send-button" aria-label="Send" inert={!showSend} disabled={!canSend}>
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
